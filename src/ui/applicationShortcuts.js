import { STYLE_KEYS } from './styleOrder.js';

// 1-6 select the styles in the one mode order (`STYLE_ORDER`):
// Normal, FLIR, NVG, CRT, Noir, Anime.

/**
 * Bind the application's existing bubbling keyboard shortcuts.
 * Capture-phase surfaces keep first refusal. The caller owns each action and
 * persistence; form controls keep native typing, and a key held with Cmd,
 * Ctrl or Alt is left to the browser.
 * @param {object} options
 * @param {Document} options.documentRef Keyboard event target.
 * @param {object} options.actions Existing application operations.
 * @returns {{destroy: Function}} Synchronous, idempotent listener cleanup.
 */
export function bindApplicationShortcuts({ documentRef, actions }) {
  const onKeyDown = (event) => {
    if (event.target?.matches?.('select, input, textarea')) return;
    // Cmd+C, Ctrl+F, Cmd+1 and the like belong to the browser and the system.
    // Shift is not a chord here: Shift+C is still C.
    if (event.metaKey || event.ctrlKey || event.altKey) return;

    if (STYLE_KEYS[event.key]) actions.setStyle(STYLE_KEYS[event.key]);
    // Escape also leaves clean view; a held V toggles it once, not per repeat.
    if (event.key === 'Escape') actions.exitCleanView?.();
    const key = event.key.toLowerCase();
    if (key === 'h') actions.toggleHud();
    if (key === 'o') actions.toggleOrbit();
    if (key === 'v' && !event.repeat) actions.toggleCleanView();
    if (key === 'f') actions.toggleLayers();
    if (key === 'd') actions.cycleDetection();
    if (key === 'c') actions.toggleCctv();
    // P copies the point under the mouse; a held P does not copy again.
    if (key === 'p' && !event.repeat) actions.copyCursorPoint?.();
    // Shift+N toggles north-lock (plain N remains one-shot north-up).
    if (key === 'n' && event.shiftKey && !event.repeat)
      actions.toggleNorthLock?.();
  };
  documentRef.addEventListener('keydown', onKeyDown);
  return {
    destroy() {
      documentRef.removeEventListener('keydown', onKeyDown);
    },
  };
}
