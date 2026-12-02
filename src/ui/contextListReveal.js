import { showContextList } from './contextLists.js';
import { isContextRailCovered } from './mobileSheets.js';

/**
 * Select list `id` in Context and bring Context forward: unfolded on a
 * desktop, its sheet open on a phone. Never replaces an open phone sheet; in
 * the Cockpit, or while the Context rail is covered, only the tab is selected.
 * @param {string} id A CONTEXT_LISTS id.
 * @param {{chrome: object, cockpit: object, display: object}} stores The
 *   panel chrome, Cockpit and display stores of the caller's Pinia.
 */
export function revealContextList(id, { chrome, cockpit, display }) {
  if (!showContextList(id)) return;
  if (cockpit.presence?.active || isContextRailCovered()) return;
  const phone = display.phoneShell;
  if (phone?.enabled) {
    if (!phone.sheet) chrome.act('reveal', 'global-context-panel');
    return;
  }
  if (chrome.panels['global-context-panel']?.collapsed)
    chrome.act('toggle', 'global-context-panel');
}
