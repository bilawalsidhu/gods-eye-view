import { CONTEXT_LISTS, showContextList } from './contextLists.js';
import { useCockpitStore } from './stores/cockpit.js';
import { useDisplayStore } from './stores/display.js';
import { usePanelChromeStore } from './stores/panelChrome.js';

/**
 * Show a list in Context and bring Context forward: unfolded on a desktop,
 * its sheet open on a phone. A phone sheet the person has open stays, and the
 * Cockpit keeps Context hidden; the list still waits on its tab.
 * @param {string} id A CONTEXT_LISTS id.
 */
export function revealContextList(id) {
  if (!CONTEXT_LISTS.some((list) => list.id === id)) return;
  showContextList(id);
  if (useCockpitStore().presence?.active) return;
  const chrome = usePanelChromeStore();
  const phone = useDisplayStore().phoneShell;
  if (phone?.enabled) {
    if (!phone.sheet) chrome.act('reveal', 'global-context-panel');
    return;
  }
  if (chrome.panels['global-context-panel']?.collapsed)
    chrome.act('toggle', 'global-context-panel');
}
