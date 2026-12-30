import { shallowRef } from 'vue';

// Chat docked beside the search bar covers the start-side panels, which stay
// as they were underneath. Whoever covers them registers how to step aside,
// so asking for a panel that is open but covered shows it.
const covers = new Set();

/** Whether something covers the start-side panels, for a view to follow. */
export const startPanelsCovered = shallowRef(false);

/**
 * Register what covers the start-side panels.
 * @param {() => void} stepAside Uncovers them.
 * @returns {() => void} Call it once they are uncovered.
 */
export function coverStartPanels(stepAside) {
  const cover = { stepAside };
  covers.add(cover);
  startPanelsCovered.value = true;
  return () => {
    covers.delete(cover);
    startPanelsCovered.value = covers.size > 0;
  };
}

/**
 * Uncover the start-side panels.
 * @returns {boolean} Whether something was covering them.
 */
export function uncoverStartPanels() {
  const covering = [...covers];
  for (const { stepAside } of covering) stepAside();
  return covering.length > 0;
}

/**
 * The column chat shares with the start-side panels while it is docked beside
 * the search bar, or null: the edges the panels keep to, in viewport pixels.
 * `start` is where the rail starts, `width` how wide the panels beside it are.
 * @type {import('vue').ShallowRef<{top: number, bottom: number, start: number, width: number}|null>}
 */
export const startColumn = shallowRef(null);

let openCompanion = null;
// Chat opened before the panels were ready for it.
let companionAwaited = false;

/**
 * Register what opens the start-side panel chat opens with.
 * @param {() => void} open
 * @returns {() => void} Withdraws it.
 */
export function provideStartCompanion(open) {
  openCompanion = open;
  if (companionAwaited && startColumn.value) open();
  companionAwaited = false;
  return () => {
    if (openCompanion === open) openCompanion = null;
  };
}

/** Open the start-side panel chat opens with, above it. */
export function openStartCompanion() {
  if (openCompanion) openCompanion();
  else companionAwaited = true;
}
