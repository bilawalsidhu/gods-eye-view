/** Own rail measurement and layout scheduling. */
import { watch } from 'vue';
import { layoutLeftPanelRail, layoutRightPanelRail } from './panelRails.js';
import { isPanelRailMutation } from './panelRailCatalog.js';
import { isRailScrollerMutation } from './rightPanelRail.js';
import { PanelRoom } from './panelRoom.js';
import { holdLeftPanelEdge, panelEdge } from './panelEdge.js';
import { startColumn, startPanelsCovered } from './coveredStartPanels.js';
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
/** A layer row's name, count and status: words that change as data comes. */
const ROW_WORDS_SELECTOR = '.data-toggle-head';
/** The modes that place or hide the side panels themselves. */
const OWN_PANEL_LAYOUT =
  '.context-docked, .cockpit-mode, .ui-clean-view, .recording-mode, .scene-playback-mode';
export class PanelLayoutController {
  constructor({
    readHud,
    scheduleCockpitLayout,
    presentPanel,
    readDisplayScrollTop,
    standFocus = () => {},
  }) {
    this.readHud = readHud;
    this.scheduleCockpitLayout = scheduleCockpitLayout;
    this._presentPanel = presentPanel;
    this.readDisplayScrollTop = readDisplayScrollTop;
    this._standFocus = standFocus;
    this._panelRoom = new PanelRoom();
    /** The side's stack a panel last opened in. */
    this.latestStack = null;
    // A panel moved over its rail, or back, changes the room beside it.
    this._stopPanelEdge = watch(panelEdge, () =>
      this._scheduleAdaptivePanelLayout({ settle: true }),
    );
    this.destroyed = false;
    this._adaptivePanelSettleTimer = null;
    this._leftStackCockpitModeHandler = null;
    this._leftStackCollapsedHeights = new Map();
    this._leftStackHudTransitionHandler = null;
    this._leftStackLayoutFrame = null;
    this._leftStackMutationObserver = null;
    this._leftStackPreferredPanelId = null;
    this._leftStackReconsiderAutoCollapse = false;
    this._leftStackResizeObserver = null;
    // The rows' words whose size `_leftStackResizeObserver` watches.
    this._watchedRowWords = new Set();
    this._rightStackHudTransitionHandler = null;
    this._rightStackLayoutFrame = null;
    // Whether more than what the panels' scrollers hold changed since the
    // last pass.
    this._rightStackChanged = true;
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
          contentsOnly: records.every(
            (record) =>
              isPanelRailMutation(record) || isRailScrollerMutation(record),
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

  _scheduleRightPanelLayout({
    reconsiderAutoCollapse = false,
    contentsOnly = false,
  } = {}) {
    if (this.destroyed) return;
    if (!contentsOnly) this._rightStackChanged = true;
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
      const contentsOnly = !this._rightStackChanged;
      this._rightStackChanged = false;
      this._syncRightPanelAdaptiveLayout({ contentsOnly });
      this._settlePanelRoom();
    });
  }

  /** Whether a panel is closed only because the window has no room for it. */
  foldedForRoom(panel) {
    return this._panelRoom.holds(panel);
  }

  /** Fold one side's panel where the window has no room for both. */
  _settlePanelRoom() {
    const { body } = document;
    if (!this._leftPanelStack || !this._rightPanelStack) return;
    // A phone's sheet shows its panels one above the other.
    if (body.classList.contains('mobile-shell')) {
      this._panelRoom.release();
      return;
    }
    // Shrunk back to its panel, Context is the one in use: it stays.
    if (body.classList.contains('context-docked'))
      this.latestStack = this._rightPanelStack;
    // These lay the panels out, or hide them, on their own.
    if (body.matches(OWN_PANEL_LAYOUT)) return;
    this._panelRoom.settle({
      left: this._leftPanelStack,
      right: this._rightPanelStack,
      width: window.innerWidth,
      latest: this.latestStack,
      present: (panel, patch) => {
        const focused = panel.contains(document.activeElement);
        this._presentPanel(panel, patch);
        if (focused && patch.collapsed) this._standFocus(panel.id);
      },
    });
  }

  _syncRightPanelAdaptiveLayout({ contentsOnly = false } = {}) {
    if (this.destroyed) return;
    layoutRightPanelRail({
      contentsOnly,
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
        if (
          records.every(
            (record) =>
              isPanelRailMutation(record) || this._isWatchedRowWords(record),
          )
        )
          return;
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
      // What is on the page (`rail/rootClass.js`): the World Timeline coming
      // or going lifts the dock and the HUD's foot without resizing them.
      this._leftStackMutationObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['class'],
      });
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

    this._stopStartColumn = watch(
      startColumn,
      (column) => this._followStartColumn(column),
      { flush: 'sync' },
    );
    if (startColumn.value) this._followStartColumn(startColumn.value);
    // Measured under chat, a panel's hidden content counted for nothing.
    this._stopCovered = watch(
      startPanelsCovered,
      (covered) => {
        if (covered) return;
        this._leftPanelsUncovered = true;
        this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
      },
      { flush: 'sync' },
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
      if (this._leftPanelsUncovered) this._settleLeftEasing();
      this._leftPanelsUncovered = false;
      this._layoutLeftPanelsNow();
    });
  }

  _layoutLeftPanelsNow() {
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
    this._settlePanelRoom();
  }

  /**
   * Watch the size of every row's words, and let go of rows that are gone.
   * A layout reads the rows' heights, not their words: with these watched,
   * a count that changes several times a second lays the rail out only when
   * it changes a row's size (its line wraps), not each time.
   */
  _watchRowWords() {
    const observer = this._leftStackResizeObserver;
    if (!observer) return;
    const watched = this._watchedRowWords;
    for (const words of watched) {
      if (this._leftPanelStack.contains(words)) continue;
      observer.unobserve(words);
      watched.delete(words);
    }
    for (const words of this._leftPanelStack.querySelectorAll(
      ROW_WORDS_SELECTOR,
    )) {
      if (watched.has(words)) continue;
      observer.observe(words);
      watched.add(words);
    }
  }

  /** Whether a mutation only changed what a watched row says. */
  _isWatchedRowWords(record) {
    if (record.type === 'attributes') return false;
    const { target } = record;
    const element = target.nodeType === 1 ? target : target.parentElement;
    const words = element?.closest?.(ROW_WORDS_SELECTOR);
    return Boolean(words) && this._watchedRowWords.has(words);
  }

  /**
   * Line the left stack up with chat while the two share a column. At once,
   * not with the next layout pass: chat measures the panels as it leaves.
   */
  _followStartColumn(column) {
    const stack = this._leftPanelStack;
    if (!stack) return;
    holdLeftPanelEdge(Boolean(column));
    for (const [name, value] of [
      [
        '--left-stack-x',
        column && `calc(${column.start}px + var(--panel-rail-clearance))`,
      ],
      ['width', column && `${column.width}px`],
      ['--side-panel-min-expanded-width', column && `${column.width}px`],
      ['--start-column-width', column && `${column.width}px`],
    ])
      if (value) stack.style.setProperty(name, value);
      else stack.style.removeProperty(name);
    this._scheduleLeftPanelLayout({ reconsiderAutoCollapse: true });
    if (column) return;
    // Twice: for this measurement, and for chat's.
    this._settleLeftEasing();
    this._layoutLeftPanelsNow();
    this._settleLeftEasing();
  }

  /**
   * End what still eases the left panels into place or into view: until then
   * they measure as they were, and hidden content measures empty.
   */
  _settleLeftEasing() {
    const stack = this._leftPanelStack;
    for (const easing of stack.getAnimations?.({ subtree: true }) ?? []) {
      const target = easing.effect?.target;
      if (
        easing.transitionProperty === 'visibility' ||
        target === stack ||
        target?.parentElement === stack
      )
        easing.finish();
    }
  }

  _syncLeftPanelAdaptiveLayout() {
    if (this.destroyed) return;
    this._watchRowWords();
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
      column: startColumn.value,
    });
  }
  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this._stopPanelEdge();
    this._stopStartColumn?.();
    this._stopCovered?.();
    holdLeftPanelEdge(false);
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
    this._watchedRowWords.clear();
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
