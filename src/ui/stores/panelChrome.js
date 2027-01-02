import { defineStore } from 'pinia';
import { shallowRef } from 'vue';

/**
 * @typedef {object} PanelChromeHandlers
 * @property {(panelId: string) => void} toggle A collapse button's click.
 * @property {(panelId: string) => void} close Close a panel, shown or not.
 * @property {(panelId: string) => void} reveal Bring a panel's phone sheet forward.
 */

/**
 * @typedef {object} PanelState
 * @property {boolean} collapsed Whether the panel is closed, by the person or
 *   by its layout.
 * @property {?('layout'|'accordion')} auto Why a layout closed the panel
 *   (`layout-auto-collapsed`, `accordion-collapsed`), or null when the
 *   person's own choice stands.
 */

/** A panel's state before its owner has said otherwise. */
const BLANK = Object.freeze({
  collapsed: false,
  auto: null,
});

/**
 * Each panel's disclosure state, which its root (`vPanelState`) and its
 * collapse and rail buttons render. PanelChrome owns the panels: it and the
 * layouts it runs publish here whenever a panel opens or closes, and it
 * connects the buttons' clicks; the views only render and forward clicks.
 */
export const usePanelChromeStore = defineStore('gev-panel-chrome', () => {
  /**
   * `{[panelId]: PanelState}`, frozen; a panel is absent until its owner
   * first presents it, and it keeps its markup's classes until then.
   */
  const panels = shallowRef(Object.freeze({}));
  const rightRailOpenRevision = shallowRef(0);

  function claimRightRail(token) {
    if (owns(token)) rightRailOpenRevision.value++;
  }
  /** @type {{handlers: PanelChromeHandlers}|null} */
  let owner = null;

  /**
   * Present the panels for an owner, replacing any earlier owner. The
   * buttons start from the new owner's states, not the last owner's.
   * @param {PanelChromeHandlers} handlers
   * @returns {object} Token for publish() and detach().
   */
  function connect(handlers) {
    owner = { handlers };
    panels.value = Object.freeze({});
    return owner;
  }

  /** @returns {boolean} Whether `token` is the owner presenting now. */
  function owns(token) {
    return !!token && token === owner;
  }

  /**
   * Merge `patch` into a panel's state for the owner holding `token`; an
   * unchanged state is not republished.
   * @param {object} token
   * @param {string} panelId
   * @param {Partial<PanelState>} patch
   */
  function publish(token, panelId, patch) {
    if (!owns(token) || !panelId) return;
    const prior = panels.value[panelId];
    const next = { ...BLANK, ...prior, ...patch };
    if (prior && Object.keys(BLANK).every((key) => prior[key] === next[key]))
      return;
    panels.value = Object.freeze({
      ...panels.value,
      [panelId]: Object.freeze(next),
    });
  }

  /**
   * Stop forwarding clicks for the owner holding `token`; the buttons keep
   * the last state it presented. A later owner is left alone.
   */
  function detach(token) {
    if (token === owner) owner = null;
  }

  /**
   * Forward a button's click to the owner, if one is connected.
   * @param {keyof PanelChromeHandlers} name
   * @param {string} panelId
   */
  function act(name, panelId) {
    owner?.handlers[name]?.(panelId);
  }

  return {
    panels,
    rightRailOpenRevision,
    claimRightRail,
    connect,
    owns,
    publish,
    detach,
    act,
  };
});

export function revealDataLayers(chrome) {
  chrome.act('reveal', 'data-panel');
  if (chrome.panels['data-panel']?.collapsed !== false)
    chrome.act('toggle', 'data-panel');
}
