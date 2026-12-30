/** Own panel collapsed-state preferences and the one-time layout-reset notice. */
import { t } from '../i18n/index.js';
import { readPanelState } from './rail/panelState.js';
/** Versioned localStorage namespace prefix to invalidate stale panel layouts. */
const PANEL_LAYOUT_STORAGE_VERSION = 'v6';
/**
 * Position keys are versioned separately from collapsed-state keys. The rails
 * now lay panels out themselves and store no position; the version still names
 * the layout-reset notice and the documented key.
 */
const PANEL_POSITION_STORAGE_VERSION = 'v8';
/** Floating panels' stored positions and hint flag: nothing reads them now. */
const RETIRED_PANEL_KEY_PREFIXES = [
  `godsEyeView.${PANEL_POSITION_STORAGE_VERSION}.panelPos.`,
  `godsEyeView.${PANEL_POSITION_STORAGE_VERSION}.panelFloatHintShown`,
];
export class PanelPositionControls {
  constructor({ presentPanel, shownPanel = readPanelState, showToast }) {
    this._presentPanel = presentPanel;
    this._shownPanel = shownPanel;
    this._showToast = showToast;
  }

  _maybeNotifyLayoutReset() {
    this._dropRetiredPanelKeys();
    try {
      const marker = `godsEyeView.${PANEL_POSITION_STORAGE_VERSION}.layoutResetNotified`;
      if (localStorage.getItem(marker)) return;
      localStorage.setItem(marker, '1');
      const hadOldPositions = Object.keys(localStorage).some((key) =>
        key.startsWith('godsEyeView.v6.panelPos.'),
      );
      if (hadOldPositions) {
        this._showToast(
          t('Panel layout updated — positions reset to new defaults'),
        );
      }
    } catch {
      // storage unavailable
    }
  }

  _dropRetiredPanelKeys() {
    try {
      for (const key of Object.keys(localStorage))
        if (RETIRED_PANEL_KEY_PREFIXES.some((prefix) => key.startsWith(prefix)))
          localStorage.removeItem(key);
    } catch {
      // storage unavailable
    }
  }

  /**
   * One-time cleanup for visitors whose storage holds a stray `'0'` on
   * `pp-toggles` written by the old wheel-trap, tour, or style-hotkey paths.
   */
  _resetStrayDisplayOpen() {
    try {
      const marker = `${this._panelCollapseStorageKey('pp-toggles')}.reset1`;
      if (localStorage.getItem(marker)) return;
      localStorage.setItem(marker, '1');
      if (
        localStorage.getItem(this._panelCollapseStorageKey('pp-toggles')) ===
        '0'
      )
        localStorage.removeItem(this._panelCollapseStorageKey('pp-toggles'));
    } catch {
      // storage unavailable
    }
  }

  _panelCollapseStorageKey(panelId) {
    return `godsEyeView.${PANEL_LAYOUT_STORAGE_VERSION}.panelCollapsed.${panelId}`;
  }

  _companionStorageKey() {
    return `godsEyeView.${PANEL_LAYOUT_STORAGE_VERSION}.closedAboveChat.data-panel`;
  }

  /** Whether the person last closed Data Layers while it was above chat. */
  companionClosed() {
    try {
      return localStorage.getItem(this._companionStorageKey()) === '1';
    } catch {
      return false;
    }
  }

  saveCompanionClosed(closed) {
    try {
      if (closed) localStorage.setItem(this._companionStorageKey(), '1');
      else localStorage.removeItem(this._companionStorageKey());
    } catch {
      // storage unavailable
    }
  }

  _restorePanelCollapsedState(panelId, { allowStored = true } = {}) {
    const panelEl = document.getElementById(panelId);
    if (!panelEl) return;
    let collapsed = this._shownPanel(panelEl).collapsed;
    let stored = null;
    if (allowStored) {
      try {
        stored = localStorage.getItem(this._panelCollapseStorageKey(panelId));
        if (stored === '1') collapsed = true;
        if (stored === '0') collapsed = false;
      } catch {
        // storage unavailable
      }
    }
    // VISUAL starts COLLAPSED for a first-time visitor, then respects the
    // user's persisted choice like every other panel.
    if (panelId === 'pp-toggles' && stored === null) collapsed = true;
    this._presentPanel(panelEl, { collapsed });
    // Bodies that expand themselves on first appearance must not override a
    // choice the user (or a share link) already made.
    if (panelEl.dataset)
      panelEl.dataset.collapsedPreference = !allowStored
        ? 'share'
        : stored === null
          ? 'default'
          : 'stored';
  }

  _savePanelCollapsedState(panelId, collapsed) {
    const panelEl =
      typeof document !== 'undefined'
        ? document.getElementById?.(panelId)
        : null;
    if (panelEl?.dataset) panelEl.dataset.collapsedPreference = 'stored';
    try {
      localStorage.setItem(
        this._panelCollapseStorageKey(panelId),
        collapsed ? '1' : '0',
      );
    } catch {
      // storage unavailable
    }
  }
}
