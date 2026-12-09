import { defineStore } from 'pinia';
import { ref, shallowRef } from 'vue';

/**
 * The Areas tab in Context: whether it is shown, the area whose page is
 * open, the list's search and sort, and the groups the person folded or
 * opened against their default (a group over AREA_FOLD_AFTER opens folded,
 * areaList.js).
 */
export const useAreasStore = defineStore('gev-areas', () => {
  const shown = ref(false);
  const openId = ref(null);
  const query = ref('');
  /** @type {import('vue').Ref<'used'|'name'|'size'>} */
  const sort = ref('used');
  // Replaced, not changed in place, so the view sees each change.
  const unfolded = shallowRef(new Set());
  const folded = shallowRef(new Set());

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
    show();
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
    show,
    leave,
    openArea,
    closeArea,
    isFolded,
    toggleGroup,
    reconcile,
  };
});
