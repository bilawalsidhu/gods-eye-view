/** Own rail measurement and layout scheduling. */
import { layoutLeftPanelRail, layoutRightPanelRail } from './panelRails.js';
import { isPanelRailMutation } from './panelRailCatalog.js';
import { visibleObstacles } from './panelRailGeometry.js';
import { flushDisplayedPanelContent } from './rail/panelContent.js';
const COCKPIT_LAYOUT_SETTLE_MS = 240;
const SINGLE_LINE_DATA_SELECTOR =
  '.data-count, .data-toggle-btn, .data-auto-chip';
const DIGIT_RUN_RE = /\d+/g;

/**
 * Whether a stack MutationRecord cannot change panel height or lane geometry:
 * mutations inside the icon rail, or single-line/numeric `characterData` ticks
 * inside collapsed, hidden, or fixed-line readouts.
 * @param {MutationRecord} record Observed mutation.
 */
export function isSizeInvariantRailMutation(record) {
  if (!record) return true;
  if (isPanelRailMutation(record)) return true;
  if (record.type !== 'characterData') return false;
  const node = record.target;
  const element = node?.nodeType === 1 ? node : node?.parentElement;
  if (!element) return true;
  if (element.closest?.('.collapsed, [hidden]')) return true;
  const next = typeof node?.data === 'string' ? node.data : null;
  const prev = typeof record.oldValue === 'string' ? record.oldValue : null;
  if (prev !== null && next !== null) {
    if (prev === next) return true;
    if (prev.includes('\n') || next.includes('\n')) return false;
    if (!prev.trim() || !next.trim()) return false;
    if (element.closest?.(SINGLE_LINE_DATA_SELECTOR)) return true;
    if (
      Math.abs(prev.length - next.length) <= 3 &&
      prev.replace(DIGIT_RUN_RE, '#') === next.replace(DIGIT_RUN_RE, '#')
    ) {
      return true;
    }
    const whiteSpace =
      globalThis.window?.getComputedStyle?.(element)?.whiteSpace;
    if (whiteSpace === 'nowrap') return true;
  }
  return false;
}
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
    this._adaptivePanelSettleTimer = null;
    this._leftStackCockpitModeHandler = null;
    this._leftStackCollapsedHeights = new Map();
    this._leftStackHudTransitionHandler = null;
    this._panelLayoutFrame = null;
    this._leftStackLayoutPending = false;
    this._rightStackLayoutPending = false;
    this._leftStackMutationObserver = null;
    this._leftStackPreferredPanelId = null;
    this._leftStackReconsiderAutoCollapse = false;
    this._leftStackResizeObserver = null;
    this._rightStackHudTransitionHandler = null;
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
        if (records.every(isSizeInvariantRailMutation)) return;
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
        characterDataOldValue: true,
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

  _schedulePanelLayoutFrame() {
    if (this.destroyed || this._panelLayoutFrame !== null) return;
    this._panelLayoutFrame = requestAnimationFrame(() => {
      if (this.destroyed) return;
      this._panelLayoutFrame = null;
      this._flushPanelLayout();
    });
  }

  _flushPanelLayout() {
    if (this.destroyed) return;
    const runLeft =
      this._leftStackLayoutPending && Boolean(this._leftPanelStack);
    let runRight =
      this._rightStackLayoutPending && Boolean(this._rightPanelStack);
    this._leftStackLayoutPending = false;
    this._rightStackLayoutPending = false;
    if (!runLeft && !runRight) return;
    // Whatever showed a panel since (a mode, a class), its content is
    // current before either rail measures it.
    flushDisplayedPanelContent();
    if (runLeft && this._leftStackReconsiderAutoCollapse) {
      this._leftStackReconsiderAutoCollapse = false;
      for (const panel of this._leftPanelStack.querySelectorAll(
        '.layout-auto-collapsed',
      )) {
        this._presentPanel(panel, { collapsed: false, auto: null });
      }
    }
    if (runRight && this._rightStackReconsiderAutoCollapse) {
      this._rightStackReconsiderAutoCollapse = false;
      for (const panel of this._rightPanelStack.querySelectorAll(
        '.layout-auto-collapsed',
      )) {
        this._presentPanel(panel, { collapsed: false, auto: null });
      }
    }
    // Share obstacle visibility + rect reads across both rails in one frame so
    // shared obstacles are measured once before either rail writes styles.
    const obstacleCache = new Map();
    if (
      runLeft &&
      runRight &&
      typeof window?.getComputedStyle === 'function' &&
      typeof this._rightPanelStack?.contains === 'function'
    ) {
      visibleObstacles(
        document.querySelectorAll(RIGHT_STACK_OBSTACLE_SELECTOR),
        this._rightPanelStack,
        (element) => window.getComputedStyle(element),
        obstacleCache,
      );
    }
    if (runLeft) {
      this._syncLeftPanelAdaptiveLayout({
        obstacleCache,
        onAligned: () => {
          if (this._rightPanelStack) runRight = true;
        },
      });
    }
    if (runRight) {
      this._syncRightPanelAdaptiveLayout({ obstacleCache });
    }
  }

  _scheduleRightPanelLayout({ reconsiderAutoCollapse = false } = {}) {
    if (this.destroyed || !this._rightPanelStack) return;
    if (reconsiderAutoCollapse) this._rightStackReconsiderAutoCollapse = true;
    this._rightStackLayoutPending = true;
    this._schedulePanelLayoutFrame();
  }

  _syncRightPanelAdaptiveLayout({ obstacleCache = null } = {}) {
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
      obstacleCache,
    });
  }

  _initLeftPanelAdaptiveLayout() {
    if (this.destroyed) return;
    const stack = this._leftPanelStack;
    if (!stack) return;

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
        if (records.every(isSizeInvariantRailMutation)) return;
        this._scheduleLeftPanelLayout();
      });
      this._leftStackMutationObserver.observe(stack, {
        subtree: true,
        childList: true,
        characterData: true,
        characterDataOldValue: true,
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
    if (this.destroyed || !this._leftPanelStack) return;
    if (reconsiderAutoCollapse) this._leftStackReconsiderAutoCollapse = true;
    this._leftStackLayoutPending = true;
    this._schedulePanelLayoutFrame();
  }

  _syncLeftPanelAdaptiveLayout({
    obstacleCache = null,
    onAligned = () => this._scheduleRightPanelLayout(),
  } = {}) {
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
      onAligned,
      obstacleCache,
    });
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._leftStackLayoutPending = false;
    this._rightStackLayoutPending = false;
    for (const field of ['_panelLayoutFrame', '_cockpitLayoutFrame']) {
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
