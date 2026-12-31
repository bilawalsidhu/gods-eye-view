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
 * Where the start-side panels and their rail start, in viewport pixels, or
 * null before they are laid out. Chat docked beside the search bar opens on
 * this line, so opening it moves neither them nor Context, which starts on
 * the same line.
 * @type {import('vue').ShallowRef<number|null>}
 */
export const startPanelsTop = shallowRef(null);

/**
 * Where the start-side panels end while chat is docked beside the search bar
 * under them, in viewport pixels, or null.
 * @type {import('vue').ShallowRef<number|null>}
 */
export const startPanelsBottom = shallowRef(null);
