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

export const useAreasStore = defineStore('gev-areas', () => {
  const shown = ref(false);
  const openId = ref(null);
  const query = ref('');
  /** @type {import('vue').Ref<'used'|'name'|'size'>} */
  const sort = ref('used');
  // Replaced, not changed in place, so the view sees each change.
  const unfolded = shallowRef(new Set());
  const folded = shallowRef(new Set());
  // Bumped by each area opened, so Context comes forward on Areas (a click
  // on the map, a shape just drawn); ContextView watches it.
  const revealRevision = ref(0);

  function show() {
    shown.value = true;
  }
  function leave() {
    shown.value = false;
    openId.value = null;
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
  /** Close the page of an area that is gone. */
  function reconcile(existingIds) {
    if (openId.value && !existingIds?.has(openId.value)) openId.value = null;
  }

  return {
    shown,
    openId,
    query,
    sort,
    unfolded,
    folded,
    revealRevision,
    show,
    leave,
    openArea,
    reveal,
    closeArea,
    isFolded,
    toggleGroup,
    reconcile,
  };
});
