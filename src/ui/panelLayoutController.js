/** Own rail measurement and layout scheduling. */
import { layoutLeftPanelRail, layoutRightPanelRail } from './panelRails.js';
import { isPanelRailMutation } from './panelRailCatalog.js';
import { flushDisplayedPanelContent } from './rail/panelContent.js';
const COCKPIT_LAYOUT_SETTLE_MS = 240;
/** The fixed UI regions either accordion's lane can meet. */
const SHARED_STACK_OBSTACLES = [
  '#cockpit-hud .cockpit-topline',
  '#cockpit-hud .cockpit-topline > div',
  '#title-bar',
  '#style-indicator',
  '#top-center-actions',
  '#traffic-sync-chip',
  '#cctv-sync-chip',
  '#intel-hud .hud-top-left',
  '#intel-hud .hud-top-right',
  '#intel-hud .hud-bottom-left',
  '#intel-hud .hud-bottom-right',
  '#intel-hud .hud-bottom-bar',
  '#intel-hud .hud-left-edge',
  '#intel-hud .hud-right-edge',
  '#cockpit-context',
  '#cockpit-orbital-readout',
  '.cockpit-radar-console',
  '#cesium-credits .cesium-credit-logoContainer',
  '#cesium-credits .cesium-credit-textContainer',
  '#gev-credits',
  '#gev-voice-control',
  '#world-timeline',
];
/**
 * Fixed UI regions that can occupy the left accordion's vertical lane.
 * Rectangles are filtered at runtime for visibility and horizontal overlap,
 * so right-side/center controls do not reduce the lane unless they actually
 * intersect it at the current viewport size.
 */
const LEFT_STACK_OBSTACLE_SELECTOR = [
  ...SHARED_STACK_OBSTACLES,
  '#pp-toggles',
  '#param-slider-panel',
].join(', ');
/**
 * Fixed UI regions that can occupy the right control lane. Runtime rectangle
 * filtering keeps the rail clear of whichever HUD variant is currently
 * visible without tying the layout to one screen height.
 */
const RIGHT_STACK_OBSTACLE_SELECTOR = [
  // The docked view and the radio mini player while they sit in the corner
  // (in the column under Context they are room the column keeps instead,
  // data-corner-reserve), and the corner buttons (Power up, the language
  // picker): the rail stops above them.
  '.context-corner:not(.context-corner--column)',
  '#corner-actions',
  '#gev-stories .gs-entry',
  ...SHARED_STACK_OBSTACLES,
  '#cockpit-signal-stream',
  '#command-dock',
].join(', ');

// The accordion marker already means "presented closed, remembered open".
// Track only folds we own. A manual close clears the marker, and opening
// another drawer on the same side supersedes the old one.
export class PanelColumns {
  folded = new Map();
  previous = new Set();
  preferred = null;
  assistantPriority = null;

  // The phone shell restores accordion folds. Re-entering desktop with
  // both drawers open is a resize, not a request for the second drawer.
  suspend() {
    this.folded.clear();
    this.previous = null;
  }

  fit({ left, right, width, rtl, assistant, focus, present }) {
    const stacks = [left, right];
    for (const [panel] of this.folded) {
      if (
        !panel.classList.contains('accordion-collapsed') ||
        !stacks.includes(panel.parentElement)
      )
        this.folded.delete(panel);
    }
    const panels = stacks.map((stack) =>
      stack.querySelector(
        ':scope > [data-panel-id]:not(.collapsed):not([hidden])',
      ),
    );
    for (const panel of panels) {
      if (!panel || !this.previous || this.previous.has(panel)) continue;
      this.assistantPriority = null;
      this.preferred = panel;
    }
    this.previous = new Set(panels.filter(Boolean));
    const entries = stacks.map((stack, index) => {
      const current = panels[index];
      const saved = [...this.folded.keys()].find(
        (p) => p.parentElement === stack,
      );
      if (current && saved) this.folded.delete(saved);
      const panel = current || saved;
      if (!panel || panel.hidden) return null;
      const rect = panel.getBoundingClientRect();
      // Measure from the logical edge, including the rail gap and any
      // edge-switch shift. Collapsed drawers have no bounding box.
      const extent =
        this.folded.get(panel) ??
        ((index === 0) !== rtl ? rect.right : width - rect.left);
      if (!this.folded.has(panel) && !rect.width) return null;
      return { panel, extent };
    });
    const [start, end] = entries;
    // Opening the assistant should leave Inspect, Directions and Runs
    // usable. A subsequent drawer request can still take priority.
    if (!assistant) this.assistantPriority = null;
    else if (!this.assistant && end) this.assistantPriority = end.panel;
    this.assistant = assistant;
    const keep = new Set(entries.filter(Boolean));
    const protectedPanel = focus?.closest?.(
      '[role="alertdialog"], [role="dialog"]',
    );
    const priority =
      entries.find((e) => e?.panel.contains(protectedPanel)) ||
      entries.find(
        (e) => e?.panel === (this.assistantPriority ?? this.preferred),
      ) ||
      end ||
      start;
    const gap = 12;
    const rail = left.getBoundingClientRect();
    const inset = assistant
      ? Math.max(8, rtl ? width - rail.right : rail.left)
      : 0;
    const fits = () => {
      const startEdge = keep.has(start) ? start.extent + gap : inset;
      const endEdge = keep.has(end) ? end.extent : assistant ? 8 : 0;
      return (
        startEdge +
          assistant +
          (assistant && keep.has(end) ? gap : 0) +
          endEdge <=
        width
      );
    };
    if (!fits()) keep.delete(priority === start ? end : start);
    if (!fits() && !priority?.panel.contains(protectedPanel))
      keep.delete(priority);
    for (const entry of entries) {
      if (!entry) continue;
      const { panel, extent } = entry;
      if (keep.has(entry) && this.folded.delete(panel)) {
        present(panel, { collapsed: false, auto: null });
        this.previous.add(panel);
      } else if (!keep.has(entry) && !this.folded.has(panel)) {
        this.folded.set(panel, extent);
        present(panel, { collapsed: true, auto: 'accordion' });
        this.previous.delete(panel);
      }
    }
  }
}

export class PanelLayoutController {
  constructor({
    readHud,
    scheduleCockpitLayout,
    presentPanel,
    readDisplayScrollTop,
  }) {
    this.readHud = readHud;
    this.scheduleCockpitLayout = scheduleCockpitLayout;
    this._presentPanel = presentPanel;
    this.readDisplayScrollTop = readDisplayScrollTop;
    this.destroyed = false;
    this._columns = new PanelColumns();
    this._timelineChanged = () => {
      const bar = document.getElementById('world-timeline');
      for (const observer of [
        this._leftStackResizeObserver,
        this._rightStackResizeObserver,
      ]) {
        if (bar === this._timeline) continue;
        if (this._timeline) observer?.unobserve(this._timeline);
        if (bar) observer?.observe(bar);
      }
      this._timeline = bar;
      this._scheduleAdaptivePanelLayout({ settle: true });
    };
    this._adaptivePanelSettleTimer = null;
    this._leftStackCockpitModeHandler = null;
    this._leftStackCollapsedHeights = new Map();
    this._leftStackHudTransitionHandler = null;
    this._leftStackLayoutFrame = null;
    this._leftStackMutationObserver = null;
    this._leftStackPreferredPanelId = null;
    this._leftStackReconsiderAutoCollapse = false;
    this._leftStackResizeObserver = null;
    this._rightStackHudTransitionHandler = null;
    this._rightStackLayoutFrame = null;
    this._rightStackMutationObserver = null;
    this._rightStackPreferredPanelId = null;
    this._rightStackReconsiderAutoCollapse = false;
    this._rightStackResizeObserver = null;
    this._cockpitLayoutFrame = null;
    this._cockpitLayoutTimer = null;
    this._leftPanelStack = document.getElementById('left-panel-stack');
    this._rightPanelStack = document.getElementById('right-context-rail');
    this._ppToggles = document.getElementById('pp-toggles');
  }
  _scheduleAdaptivePanelLayout({ settle = false } = {}) {
    if (this.destroyed) return;
    this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
    this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
    this.scheduleCockpitLayout();
    if (!settle) return;
    clearTimeout(this._adaptivePanelSettleTimer);
    this._adaptivePanelSettleTimer = setTimeout(() => {
      if (this.destroyed) return;
      this._adaptivePanelSettleTimer = null;
      this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
      this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
      this.scheduleCockpitLayout();
    }, COCKPIT_LAYOUT_SETTLE_MS);
  }

  _initRightPanelAdaptiveLayout() {
    if (this.destroyed) return;
    const stack = this._rightPanelStack;
    if (!stack || !this._ppToggles) return;

    // Visual (presets and display settings) is the last panel of the left
    // column, after the other tools, and opens from the left rail like them.
    if (typeof this._leftPanelStack?.append === 'function')
      this._leftPanelStack.append(this._ppToggles);
    else stack.prepend(this._ppToggles);
    const globalContextPanel = document.getElementById('global-context-panel');
    // Context leads the right column: it is the panel for whatever is picked,
    // with list tabs for Weather, News and Recent Imagery. Missions uses Inspect.
    if (globalContextPanel) stack.prepend(globalContextPanel);
    if (typeof ResizeObserver !== 'undefined') {
      this._rightStackResizeObserver = new ResizeObserver(() => {
        this._scheduleRightPanelLayout();
      });
      this._rightStackResizeObserver.observe(stack);
      for (const panel of [this._ppToggles, globalContextPanel]) {
        if (panel) this._rightStackResizeObserver.observe(panel);
      }
      document
        .querySelectorAll(RIGHT_STACK_OBSTACLE_SELECTOR)
        .forEach((element) => {
          this._rightStackResizeObserver.observe(element);
        });
    }

    if (typeof MutationObserver !== 'undefined') {
      this._rightStackMutationObserver = new MutationObserver((records) => {
        if (records.every(isPanelRailMutation)) return;
        this._scheduleRightPanelLayout({
          reconsiderAutoCollapse: records.some(
            (record) =>
              record.target === stack &&
              record.attributeName === 'data-corner-reserve',
          ),
        });
      });
      this._rightStackMutationObserver.observe(stack, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: [
          'class',
          'hidden',
          'data-variant',
          'data-corner-reserve',
          'data-context-moving',
        ],
      });
      const hud = document.getElementById('intel-hud');
      if (hud) {
        this._rightStackMutationObserver.observe(hud, {
          subtree: true,
          attributes: true,
          attributeFilter: ['class', 'hidden', 'data-variant'],
        });
      }
    }

    const transitionHud = document.getElementById('intel-hud');
    if (transitionHud) {
      this._rightStackHudTransitionHandler = (event) => {
        if (
          event.propertyName === 'opacity' ||
          event.propertyName === 'visibility'
        ) {
          this._scheduleRightPanelLayout({ reconsiderAutoCollapse: true });
        }
      };
      transitionHud.addEventListener(
        'transitionend',
        this._rightStackHudTransitionHandler,
      );
    }

    this._scheduleRightPanelLayout();
  }

  _scheduleRightPanelLayout({ reconsiderAutoCollapse = false } = {}) {
    if (this.destroyed) return;
    if (reconsiderAutoCollapse) this._rightStackReconsiderAutoCollapse = true;
    if (!this._rightPanelStack || this._rightStackLayoutFrame !== null) return;
    this._rightStackLayoutFrame = requestAnimationFrame(() => {
      if (this.destroyed) return;
      this._rightStackLayoutFrame = null;
      // Whatever showed a panel since (a mode, a class), its content is
      // current before this pass measures it.
      flushDisplayedPanelContent();
      if (this._rightStackReconsiderAutoCollapse) {
        this._rightStackReconsiderAutoCollapse = false;
        for (const panel of this._rightPanelStack.querySelectorAll(
          '.layout-auto-collapsed',
        )) {
          this._presentPanel(panel, { collapsed: false, auto: null });
        }
      }
      this._syncRightPanelAdaptiveLayout();
      this._fitColumns();
    });
  }

  _syncRightPanelAdaptiveLayout() {
    if (this.destroyed) return;
    layoutRightPanelRail({
      stack: this._rightPanelStack,
      obstacles: document.querySelectorAll(RIGHT_STACK_OBSTACLE_SELECTOR),
      windowRef: window,
      hud: this.readHud(),
      preferredPanelId: this._rightStackPreferredPanelId,
      onCollapse: (panel, patch) => this._presentPanel(panel, patch),
      onRetry: () => this._scheduleRightPanelLayout(),
      leftStack: this._leftPanelStack,
      displayPanel: this._ppToggles,
      readDisplayScrollTop: this.readDisplayScrollTop,
    });
  }

  _fitColumns() {
    const left = this._leftPanelStack;
    const right = this._rightPanelStack;
    if (
      !left ||
      !right ||
      window.innerWidth <= 720 ||
      document.body.classList.contains('mobile-shell')
    ) {
      this._columns.suspend();
      return;
    }
    if (
      document.body.matches(
        '.cockpit-mode, .ui-clean-view, .recording-mode, .scene-playback-mode',
      )
    )
      return;
    const assistant = document.querySelector(
      'html.assistant-panel-open #command-dock :is(#gev-chat-panel, #gev-voice-panel):not([hidden], [data-minimized], [data-floating])',
    );
    this._columns.fit({
      left,
      right,
      width: window.innerWidth,
      rtl: document.documentElement.dir === 'rtl',
      assistant: assistant?.getBoundingClientRect().width || 0,
      focus: document.activeElement,
      present: this._presentPanel,
    });
  }

  _initLeftPanelAdaptiveLayout() {
    if (this.destroyed) return;
    const stack = this._leftPanelStack;
    if (!stack) return;
    window.addEventListener('gev:timeline-layout', this._timelineChanged);
    this._timeline = document.getElementById('world-timeline');
    if (typeof MutationObserver !== 'undefined') {
      this._columnChanges = new MutationObserver(() =>
        this._scheduleLeftPanelLayout(),
      );
      this._columnChanges.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class', 'dir'],
      });
      this._columnChanges.observe(document.body, {
        attributes: true,
        attributeFilter: ['class'],
      });
      const dock = document.getElementById('command-dock');
      if (dock)
        this._columnChanges.observe(dock, {
          subtree: true,
          attributes: true,
          attributeFilter: ['data-floating', 'data-minimized'],
        });
    }

    if (typeof ResizeObserver !== 'undefined') {
      this._leftStackResizeObserver = new ResizeObserver(() => {
        this._scheduleLeftPanelLayout();
      });
      this._leftStackResizeObserver.observe(stack);
      stack.querySelectorAll(':scope > [data-panel-id]').forEach((panel) => {
        this._leftStackResizeObserver.observe(panel);
        const inner = [...panel.children].find(
          (child) => !child.classList.contains('panel-glow'),
        );
        if (inner) this._leftStackResizeObserver.observe(inner);
      });
      document
        .querySelectorAll(LEFT_STACK_OBSTACLE_SELECTOR)
        .forEach((element) => {
          this._leftStackResizeObserver.observe(element);
        });
    }

    if (typeof MutationObserver !== 'undefined') {
      this._leftStackMutationObserver = new MutationObserver((records) => {
        if (records.every(isPanelRailMutation)) return;
        this._scheduleLeftPanelLayout();
      });
      this._leftStackMutationObserver.observe(stack, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        attributeFilter: ['class'],
      });
      const hud = document.getElementById('intel-hud');
      if (hud) {
        this._leftStackMutationObserver.observe(hud, {
          attributes: true,
          attributeFilter: ['class', 'data-variant'],
        });
      }
      for (const id of ['cesium-credits', 'gev-credits']) {
        const credits = document.getElementById(id);
        if (credits)
          this._leftStackMutationObserver.observe(credits, {
            subtree: true,
            childList: true,
          });
      }
    }

    const transitionHud = document.getElementById('intel-hud');
    if (transitionHud) {
      this._leftStackHudTransitionHandler = (event) => {
        if (
          event.propertyName === 'opacity' ||
          event.propertyName === 'visibility'
        ) {
          this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
          // The Cockpit strip hangs off the HUD's REC readout, so it has to
          // remeasure on the same event: the readout keeps its rect through
          // the whole fade and only stops counting once the HUD has retired.
          this.scheduleCockpitLayout();
        }
      };
      transitionHud.addEventListener(
        'transitionend',
        this._leftStackHudTransitionHandler,
      );
    }

    this._leftStackCockpitModeHandler = () => {
      if (this.destroyed) return;
      // Cockpit mode repositions the peripheral HUD and reveals its own
      // bottom-left context card. Measure after those styles have committed so
      // the accordion remains in the same obstacle-safe lane instead of
      // jumping to a cockpit-specific top anchor.
      this._scheduleLeftPanelLayout();
      if (this._cockpitLayoutFrame !== null)
        cancelAnimationFrame(this._cockpitLayoutFrame);
      this._cockpitLayoutFrame = requestAnimationFrame(() => {
        this._cockpitLayoutFrame = null;
        this._scheduleLeftPanelLayout();
      });
      clearTimeout(this._cockpitLayoutTimer);
      this._cockpitLayoutTimer = setTimeout(() => {
        this._cockpitLayoutTimer = null;
        this._scheduleLeftPanelLayout();
      }, 300);
    };
    window.addEventListener(
      'gev:cockpit-mode-changed',
      this._leftStackCockpitModeHandler,
    );

    this._scheduleLeftPanelLayout();
  }

  _scheduleLeftPanelLayout({ reconsiderAutoCollapse = false } = {}) {
    if (this.destroyed) return;
    if (reconsiderAutoCollapse) this._leftStackReconsiderAutoCollapse = true;
    if (!this._leftPanelStack || this._leftStackLayoutFrame !== null) return;
    this._leftStackLayoutFrame = requestAnimationFrame(() => {
      if (this.destroyed) return;
      this._leftStackLayoutFrame = null;
      // Whatever showed a panel since (a mode, a class), its content is
      // current before this pass measures it.
      flushDisplayedPanelContent();
      if (this._leftStackReconsiderAutoCollapse) {
        this._leftStackReconsiderAutoCollapse = false;
        for (const panel of this._leftPanelStack.querySelectorAll(
          '.layout-auto-collapsed',
        )) {
          this._presentPanel(panel, { collapsed: false, auto: null });
        }
      }
      this._syncLeftPanelAdaptiveLayout();
      this._fitColumns();
    });
  }

  _syncLeftPanelAdaptiveLayout() {
    if (this.destroyed) return;
    const orbitalReadout = document.getElementById('cockpit-orbital-readout');
    if (
      this._leftStackResizeObserver &&
      this._observedOrbitalReadout !== orbitalReadout
    ) {
      if (this._observedOrbitalReadout)
        this._leftStackResizeObserver.unobserve(this._observedOrbitalReadout);
      if (orbitalReadout) this._leftStackResizeObserver.observe(orbitalReadout);
      this._observedOrbitalReadout = orbitalReadout;
    }
    layoutLeftPanelRail({
      stack: this._leftPanelStack,
      obstacles: document.querySelectorAll(LEFT_STACK_OBSTACLE_SELECTOR),
      windowRef: window,
      hud: this.readHud(),
      preferredPanelId: this._leftStackPreferredPanelId,
      onCollapse: (panel, patch) => this._presentPanel(panel, patch),
      onRetry: () => this._scheduleLeftPanelLayout(),
      collapsedHeights: this._leftStackCollapsedHeights,
      onAligned: () => this._scheduleRightPanelLayout(),
    });
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    window.removeEventListener('gev:timeline-layout', this._timelineChanged);
    this._columnChanges?.disconnect();
    this._columns.folded.clear();
    for (const field of [
      '_leftStackLayoutFrame',
      '_rightStackLayoutFrame',
      '_cockpitLayoutFrame',
    ]) {
      if (this[field] !== null) cancelAnimationFrame(this[field]);
      this[field] = null;
    }
    clearTimeout(this._adaptivePanelSettleTimer);
    clearTimeout(this._cockpitLayoutTimer);
    this._adaptivePanelSettleTimer = this._cockpitLayoutTimer = null;
    for (const field of [
      '_leftStackResizeObserver',
      '_leftStackMutationObserver',
      '_rightStackResizeObserver',
      '_rightStackMutationObserver',
    ]) {
      this[field]?.disconnect();
      this[field] = null;
    }
    for (const field of [
      '_leftStackHudTransitionHandler',
      '_rightStackHudTransitionHandler',
    ]) {
      if (this[field])
        document
          .getElementById('intel-hud')
          ?.removeEventListener('transitionend', this[field]);
      this[field] = null;
    }
    if (this._leftStackCockpitModeHandler)
      window.removeEventListener(
        'gev:cockpit-mode-changed',
        this._leftStackCockpitModeHandler,
      );
    this._leftStackCockpitModeHandler = null;
  }
}
