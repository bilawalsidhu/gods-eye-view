import { prefersCollapsed, readPanelState } from './rail/panelState.js';
import { usePanelChromeStore } from './stores/panelChrome.js';
import { applicationPinia } from './vueRuntime.js';
import { PanelPositionControls } from './panelPositionControls.js';
import { PanelLayoutController } from './panelLayoutController.js';
import { flushPanelContent } from './rail/panelContent.js';
import {
  bindPanelDisclosure,
  collapsePanelOnEscape,
} from './panelDisclosure.js';

const SHARE_PANEL_STATE_SPECS = Object.freeze([
  { id: 'data-panel' },
  { id: 'cctv-panel' },
  { id: 'weather-panel' },
  { id: 'news-panel' },
  { id: 'recent-imagery-panel' },
  { id: 'street-level-panel' },
  { id: 'radio-panel' },
  { id: 'scene-panel' },
  { id: 'global-context-panel' },
  { id: 'space-missions-panel' },
  { id: 'pp-toggles' },
  { id: 'param-slider-panel' },
]);
/**
 * The left panels Cockpit keeps (Data Layers, and Utilities for Directions):
 * opening one there folds the Cockpit context rail away until it closes.
 */
const COCKPIT_LEFT_PANEL_IDS = new Set(['data-panel', 'utilities-panel']);
/** Standard map-view panels cleared out of the way on a fresh Cockpit entry. */
const COCKPIT_ENTRY_COLLAPSE_PANEL_IDS = Object.freeze([
  'data-panel',
  'cctv-panel',
  'weather-panel',
  'news-panel',
  'recent-imagery-panel',
  'street-level-panel',
  'scene-panel',
  'utilities-panel',
  'pp-toggles',
  'global-context-panel',
  'space-missions-panel',
  'radio-panel',
]);

/** Own panel disclosure, docking, persistence and Cockpit rail restoration. */
export class PanelChrome {
  /**
   * Whether another left panel Cockpit keeps is open, or only folded aside
   * for this one and coming back when it closes.
   * @param {string} panelId The panel closing.
   */
  _otherCockpitLeftPanelOpen(panelId) {
    return [...COCKPIT_LEFT_PANEL_IDS].some((id) => {
      if (id === panelId) return false;
      const panel = document.getElementById(id);
      return (
        !!panel &&
        (!panel.classList.contains('collapsed') ||
          panel.classList.contains('layout-auto-collapsed'))
      );
    });
  }

  constructor({
    elements,
    operations,
    readHud,
    readCockpit,
    readShareLinks,
    readInitialShare,
    readScrollRestoreOwner,
    readDisplayScrollTop,
    readSharedCollapsed = () => undefined,
    store = usePanelChromeStore(applicationPinia()),
  }) {
    Object.assign(this, elements, operations, {
      readHud,
      readCockpit,
      readShareLinks,
      readInitialShare,
      readScrollRestoreOwner,
      readDisplayScrollTop,
      readSharedCollapsed,
    });
    this._disposed = false;
    // The collapse and rail buttons render each panel's state from the
    // store; their clicks take effect only once the chrome is initialized.
    this._chromeStore = store;
    this._chromeToken = store.connect({
      toggle: (panelId) => this._togglePanel(panelId),
      reveal: (panelId) => this._revealPanel?.(panelId),
    });
    this._cockpitPanelRestore = null;
    this._cockpitContextCollapsedForDataPanel = false;
    this._cockpitSubjectCollapsedForDataPanel = false;
    this._panelPosition = new PanelPositionControls({
      presentPanel: (panel, patch) => this._presentPanel(panel, patch),
      shownPanel: (panel) => this._shownPanel(panel),
      showToast: (message) => this._showToast(message),
    });
    this._panelLayout = new PanelLayoutController({
      readHud: () => ({
        visible: this.hud.visible,
        variant: this.hud.getVariant(),
      }),
      scheduleCockpitLayout: () => this.cockpitView?.scheduleContextLayout(),
      presentPanel: (panel, patch) => this._presentPanel(panel, patch),
      readDisplayScrollTop: () =>
        this._displayPortalScrollRestoreOwner === 'standard'
          ? this._standardDisplayScrollTop
          : this._ppToggles?.scrollTop || 0,
    });
  }
  get hud() {
    return this.readHud();
  }
  get cockpitView() {
    return this.readCockpit();
  }
  get shareLinkManager() {
    return this.readShareLinks();
  }
  get _initialShareState() {
    return this.readInitialShare();
  }
  get _displayPortalScrollRestoreOwner() {
    return this.readScrollRestoreOwner();
  }
  get _standardDisplayScrollTop() {
    return this.readDisplayScrollTop();
  }

  _initPanelChrome() {
    this._panelPosition._resetStrayDisplayOpen();
    for (const control of this._panelDisclosureControls || [])
      control.destroy();
    this._panelDisclosureControls = [];
    this._disclosurePanelIds = new Set();
    const targets = new Set(
      [
        ...document.querySelectorAll(
          '.panel-collapse-btn[data-collapse-target]',
        ),
      ]
        .map((button) => button.dataset.collapseTarget)
        .filter(Boolean),
    );
    for (const targetId of targets) {
      const panel = document.getElementById(targetId);
      if (!panel) continue;
      this._disclosurePanelIds.add(targetId);
      this._panelDisclosureControls.push(
        bindPanelDisclosure({
          panel,
          onEscape: (event) => this._collapsePanelOnEscape(event, targetId),
        }),
      );
      this._restorePanelCollapsedState(targetId, {
        allowStored: !this._initialShareState,
      });
    }
    this._maybeNotifyLayoutReset();
  }

  _collapsePanelOnEscape(event, panelId) {
    // In a phone sheet, Escape closes the sheet (mobileShell.js), not a panel.
    if (globalThis.document?.body?.hasAttribute?.('data-mobile-sheet'))
      return false;
    return collapsePanelOnEscape(event, {
      panel: document.getElementById(panelId),
      onChange: (collapsed, options) =>
        this.setPanelCollapsed(panelId, collapsed, options),
      returnFocusTo: () => this._railFocusStand(panelId),
    });
  }

  /** A collapse button's click: flip its panel. */
  _togglePanel(panelId) {
    if (this._disposed || !this._disclosurePanelIds?.has(panelId)) return;
    const panel = document.getElementById(panelId);
    if (!panel) return;
    // Opening a panel folds others too (the side accordion, Cockpit's
    // Contact card): note which open ones hold the focus.
    const focused = document.activeElement;
    const holders = [...this._disclosurePanelIds]
      .map((id) => document.getElementById(id))
      .filter((el) => el?.contains(focused) && !this._shownPanel(el).collapsed);
    const cockpit = this.cockpitView;
    const contactHeld =
      cockpit?.active &&
      !cockpit.contextCollapsed &&
      document.getElementById('cockpit-context')?.contains(focused);
    const subjectHeld =
      cockpit?.active &&
      !cockpit.subjectCardCollapsed &&
      document.getElementById('cockpit-subject-card')?.contains(focused);
    this.setPanelCollapsed(panelId, !this._shownPanel(panel).collapsed, {
      explicit: true,
    });
    const stand =
      contactHeld && cockpit.contextCollapsed
        ? document.getElementById('cockpit-context-toggle')
        : subjectHeld && cockpit.subjectCardCollapsed
          ? document.getElementById('cockpit-subject-toggle')
          : holders
              .filter((el) => this._shownPanel(el).collapsed)
              .map((el) => this._railFocusStand(el.id))
              .find(Boolean);
    stand?.focus({ preventScroll: true });
  }

  /**
   * A desktop side panel hides entirely once collapsed; its rail item takes
   * the focus its own disclosure can no longer hold. Null while the panel or
   * the item is not shown.
   * @param {string} panelId Panel element id.
   */
  _railFocusStand(panelId) {
    const panel = document.getElementById(panelId);
    if (!panel?.getClientRects || panel.getClientRects().length > 0)
      return null;
    const item = document.querySelector?.(
      `.ui-rail [data-rail-item="${panelId}"]`,
    );
    return item &&
      !item.disabled &&
      item.getClientRects().length > 0 &&
      getComputedStyle(item).visibility === 'visible'
      ? item
      : null;
  }

  _maybeNotifyLayoutReset() {
    return this._panelPosition._maybeNotifyLayoutReset();
  }

  _restorePanelCollapsedState(panelId, options1) {
    return this._panelPosition._restorePanelCollapsedState(panelId, options1);
  }

  _savePanelCollapsedState(panelId, collapsed) {
    return this._panelPosition._savePanelCollapsedState(panelId, collapsed);
  }

  _scheduleRightPanelLayout(options0) {
    return this._panelLayout._scheduleRightPanelLayout(options0);
  }

  _scheduleLeftPanelLayout(options0) {
    return this._panelLayout._scheduleLeftPanelLayout(options0);
  }

  /**
   * Present a panel's state, merged over what it shows now, to the panel
   * chrome store; its root and buttons draw it from there.
   * @param {Element|string} panelOrId
   * @param {Partial<import('./stores/panelChrome.js').PanelState>} [patch]
   */
  _presentPanel(panelOrId, patch = {}) {
    const panelEl =
      typeof panelOrId === 'string'
        ? document.getElementById(panelOrId)
        : panelOrId;
    if (!panelEl?.id) return;
    const next = { ...this._shownPanel(panelEl), ...patch };
    this._chromeStore.publish(this._chromeToken, panelEl.id, next);
    // Content skipped while the panel was closed is painted now, before the
    // layout pass measures the panel or anything reads its rows.
    if (!next.collapsed) flushPanelContent(panelEl);
  }

  /**
   * A panel's state as PanelChrome presented it, or its markup's before the
   * first presentation.
   * @param {Element} panelEl
   * @returns {import('./stores/panelChrome.js').PanelState}
   */
  _shownPanel(panelEl) {
    return this._chromeStore.panels[panelEl.id] ?? readPanelState(panelEl);
  }

  _buildSharePanelState() {
    const specs = [];
    for (const spec of SHARE_PANEL_STATE_SPECS) {
      const panelEl = document.getElementById(spec.id);
      if (!panelEl) continue;
      // Responsive auto-collapse is presentation only; the recipient should
      // restore the user's explicit expanded preference at its own viewport.
      const shown = this._shownPanel(panelEl);
      const collapsed = prefersCollapsed(shown);
      // A panel the phone shell only borrowed for a sheet shares its own state.
      const entry = {
        id: spec.id,
        collapsed: this.readSharedCollapsed(spec.id) ?? collapsed,
      };
      specs.push(entry);
    }
    return specs.length ? { specs } : null;
  }

  _restorePanelState(panelState) {
    if (!panelState || !Array.isArray(panelState.specs)) return;
    const specsById = new Map(panelState.specs.map((spec) => [spec.id, spec]));
    for (const spec of SHARE_PANEL_STATE_SPECS) {
      const state = specsById.get(spec.id);
      if (!state || typeof state.collapsed !== 'boolean') continue;
      this.setPanelCollapsed(spec.id, state.collapsed, {
        restore: true,
        persist: false,
        syncShare: false,
      });
    }
    this.shareLinkManager?.onPanelStateChange?.();
  }

  setPanelCollapsed(
    panelId,
    collapsed,
    {
      explicit = false,
      restore = false,
      persist = true,
      syncShare = true,
    } = {},
  ) {
    const panelEl = document.getElementById(panelId);
    if (!panelEl) return;
    if (explicit && !restore)
      this.shareLinkManager?.claimRestoreLane?.('panel', panelId);
    const nextCollapsed = Boolean(collapsed);
    const wasAutoCollapsed = Boolean(this._shownPanel(panelEl).auto);
    // One panel is open per desktop side: opening a side panel, whether the
    // user asked or a feature revealed it (Street Level's viewer, a selected
    // radio station), owns the whole accordion, including peers that were
    // only presentation-collapsed during a saved-state restore.
    const sideStack = [this._leftPanelStack, this._rightPanelStack].find(
      (stack) => stack && panelEl.parentElement === stack,
    );
    if (
      !restore &&
      !nextCollapsed &&
      sideStack &&
      // Phone sheets show several rail panels at once.
      !document.body?.classList?.contains('mobile-shell')
    ) {
      for (const peer of sideStack.children) {
        if (
          peer !== panelEl &&
          peer.matches('[data-panel-id]') &&
          !peer.hidden
        ) {
          this.setPanelCollapsed(peer.id, true, {
            explicit,
            persist,
            syncShare: false,
          });
        }
      }
    }
    const leftOwnerPanel = this._leftPanelStack?.contains(panelEl)
      ? panelEl
      : null;
    const rightOwnerPanel =
      panelId === 'radio-panel'
        ? document.getElementById('global-context-panel')
        : this._rightPanelStack?.contains(panelEl)
          ? panelEl
          : null;
    const priorLeftOwner = this._panelLayout._leftStackPreferredPanelId;
    const priorRightOwner = this._panelLayout._rightStackPreferredPanelId;
    if (!restore && !nextCollapsed && leftOwnerPanel) {
      this._panelLayout._leftStackPreferredPanelId = leftOwnerPanel.id;
    } else if (
      explicit &&
      !restore &&
      nextCollapsed &&
      leftOwnerPanel?.id === this._panelLayout._leftStackPreferredPanelId
    ) {
      this._panelLayout._leftStackPreferredPanelId = null;
    }
    if (!restore && !nextCollapsed && rightOwnerPanel) {
      this._panelLayout._rightStackPreferredPanelId = rightOwnerPanel.id;
    } else if (
      explicit &&
      !restore &&
      nextCollapsed &&
      rightOwnerPanel?.id === this._panelLayout._rightStackPreferredPanelId
    ) {
      this._panelLayout._rightStackPreferredPanelId = null;
    }
    // Reveal Radio's owner before the no-op check: the nested section may
    // already be expanded while its Context parent is closed.
    const contextPanel = document.getElementById('global-context-panel');
    if (
      !nextCollapsed &&
      panelId === 'radio-panel' &&
      contextPanel &&
      this._shownPanel(contextPanel).collapsed
    ) {
      this.setPanelCollapsed('global-context-panel', false, {
        explicit,
        restore,
        persist,
        syncShare,
      });
    }
    if (
      this._shownPanel(panelEl).collapsed === nextCollapsed &&
      !wasAutoCollapsed
    ) {
      if (priorLeftOwner !== this._panelLayout._leftStackPreferredPanelId) {
        this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
      }
      if (priorRightOwner !== this._panelLayout._rightStackPreferredPanelId) {
        this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
      }
      return;
    }
    if (
      !nextCollapsed &&
      this.cockpitView?.active &&
      COCKPIT_LEFT_PANEL_IDS.has(panelId)
    ) {
      // Record the fold once: opening the other left panel after the first
      // must not forget that Contact or the subject card was folded for them.
      if (!this._cockpitContextCollapsedForDataPanel)
        this._cockpitContextCollapsedForDataPanel =
          !this.cockpitView.contextCollapsed;
      if (this._cockpitContextCollapsedForDataPanel) {
        this.cockpitView.setContextCollapsed(true);
      }
      if (!this._cockpitSubjectCollapsedForDataPanel)
        this._cockpitSubjectCollapsedForDataPanel =
          !this.cockpitView.subjectCardCollapsed;
      if (this._cockpitSubjectCollapsedForDataPanel) {
        this.cockpitView.setSubjectCardCollapsed?.(true);
      }
    }
    this._presentPanel(panelEl, { collapsed: nextCollapsed, auto: null });
    if (
      nextCollapsed &&
      this.cockpitView?.active &&
      COCKPIT_LEFT_PANEL_IDS.has(panelId) &&
      !this._otherCockpitLeftPanelOpen(panelId)
    ) {
      if (this._cockpitContextCollapsedForDataPanel) {
        this._cockpitContextCollapsedForDataPanel = false;
        this.cockpitView.setContextCollapsed(false);
      }
      if (this._cockpitSubjectCollapsedForDataPanel) {
        this._cockpitSubjectCollapsedForDataPanel = false;
        this.cockpitView.setSubjectCardCollapsed?.(false);
      }
    }
    if (persist !== false && !this._persistenceHolds)
      this._savePanelCollapsedState(panelId, nextCollapsed);
    if (panelId === 'pp-toggles') {
      this._layoutRightPanels();
    }
    if (this._rightPanelStack?.contains(panelEl)) {
      this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
    }
    if (panelId === 'cctv-panel') {
      this._syncCctvPanelViewport();
    }
    this._scheduleLeftPanelLayout({
      reconsiderAutoCollapse: this._leftPanelStack?.contains(panelEl) === true,
    });
    if (syncShare) this.shareLinkManager?.onPanelStateChange?.();
  }

  /**
   * While held, panels open and close as asked but no collapsed-state choice
   * is written to localStorage. Returns an idempotent release function.
   * @returns {() => void}
   */
  suspendPanelPersistence() {
    this._persistenceHolds = (this._persistenceHolds ?? 0) + 1;
    let held = true;
    return () => {
      if (held) {
        held = false;
        this._persistenceHolds -= 1;
      }
    };
  }

  _layoutRightPanels() {
    this._scheduleRightPanelLayout();
  }
  enterCockpit() {
    // A new Cockpit session owns both side rails. Clear standard map-view
    // panels once on entry; NEXT/PREVIOUS never reaches this callback, so
    // panels the operator opens while already inside remain untouched.
    this._cockpitPanelRestore = new Map();
    this._cockpitContextCollapsedForDataPanel = false;
    this._cockpitSubjectCollapsedForDataPanel = false;
    for (const panelId of COCKPIT_ENTRY_COLLAPSE_PANEL_IDS) {
      const panel = document.getElementById(panelId);
      if (panel) {
        this._cockpitPanelRestore.set(
          panelId,
          this._shownPanel(panel).collapsed,
        );
      }
      this.setPanelCollapsed(panelId, true, {
        persist: false,
        syncShare: false,
      });
    }
    this.cockpitView?.setContextCollapsed(false);
    this.cockpitView?.setSubjectCardCollapsed?.(false);
    this.cockpitView?.setSignalCollapsed(false, { user: true });
  }
  exitCockpit() {
    const restore = this._cockpitPanelRestore;
    this._cockpitPanelRestore = null;
    this._cockpitContextCollapsedForDataPanel = false;
    this._cockpitSubjectCollapsedForDataPanel = false;
    if (!restore) return;
    for (const [panelId, wasCollapsed] of restore) {
      this.setPanelCollapsed(panelId, wasCollapsed, {
        persist: false,
        syncShare: false,
      });
    }
  }
  destroy() {
    if (this._disposed) return;
    // Cockpit's own teardown follows the chrome's: put back the panels its
    // entry closed while this owner can still present them.
    this.exitCockpit();
    this._disposed = true;
    this._chromeStore.detach(this._chromeToken);
    this._panelLayout.destroy();
    for (const control of this._panelDisclosureControls || [])
      control.destroy();
    this._panelDisclosureControls = [];
  }
}
