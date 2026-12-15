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
 * Whether a mutation can move a rail by itself: an element added or removed,
 * or an observed attribute. Text alone (a childList that adds and removes
 * only text or comments) cannot: whatever size it changes reaches the rail
 * through the ResizeObserver on the elements railSizeTargets lists, so a
 * layer count or an "N s ago" in a panel lays nothing out.
 * @param {MutationRecord} record Observed mutation.
 */
export function isStructuralRailMutation(record) {
  if (record.type !== 'childList') return record.type === 'attributes';
  for (const nodes of [record.addedNodes, record.removedNodes])
    for (const node of nodes) if (node.nodeType === 1) return true;
  return false;
}
/**
 * The elements in a stack whose sizes a rail layout reads: each panel, its
 * content wrappers (all but the glow), their children and those children's
 * children (measurePanelNaturalHeight reads the children's heights and scroll
 * heights), and the children of every scroller the measurement opens up
 * (data-rail-scroller). A panel held at its allocated height keeps its own
 * size while its content grows, so the content is observed as well.
 * @param {HTMLElement} stack A side stack.
 * @returns {Set<Element>} The elements to observe.
 */
export function railSizeTargets(stack) {
  const targets = new Set();
  const add = (nodes) => {
    for (const node of nodes ?? []) targets.add(node);
  };
  for (const panel of stack.children ?? []) {
    if (!panel.matches?.('[data-panel-id]')) continue;
    targets.add(panel);
    for (const inner of panel.children ?? []) {
      if (inner.classList.contains('panel-glow')) continue;
      targets.add(inner);
      for (const child of inner.children ?? []) {
        targets.add(child);
        add(child.children);
      }
    }
  }
  for (const scroller of stack.querySelectorAll?.('[data-rail-scroller]') ?? [])
    add(scroller.children);
  return targets;
}
/**
 * Keep a stack's ResizeObserver on the elements railSizeTargets lists as
 * panels and their content come and go. `fixed` are observed for other
 * reasons (obstacles, panels observed by name) and are never touched here.
 * @param {ResizeObserver} observer The stack's observer.
 * @param {HTMLElement} stack A side stack.
 * @param {Set<Element>} observed What this function has observed so far.
 * @param {Set<Element>} fixed Elements observed for other reasons.
 */
function observeRailSizeTargets(observer, stack, observed, fixed, heights) {
  const targets = railSizeTargets(stack);
  for (const element of observed) {
    if (targets.has(element)) continue;
    observed.delete(element);
    heights.delete(element);
    if (!fixed.has(element)) observer.unobserve(element);
  }
  for (const element of targets) {
    if (observed.has(element)) continue;
    observed.add(element);
    if (!fixed.has(element)) observer.observe(element);
  }
}
/**
 * Whether a ResizeObserver report can move a rail. Panel content (what
 * railSizeTargets adds below the panels) moves it only by its height: the
 * layout reads no content width, and a width that animates (Authoring's
 * progress fill) would otherwise lay the rails out on every frame. Anything
 * else (a stack, a panel, whose rectangles the lanes are measured from, and
 * the obstacles) moves it by any change, as before.
 * @param {ResizeObserverEntry[]} entries The observer's report.
 * @param {Set<Element>} observed The stack's content and panel targets.
 * @param {Set<Element>} fixed Elements observed for other reasons.
 * @param {WeakMap<Element, number>} heights Each content target's last height.
 */
export function resizeMovesRail(entries, observed, fixed, heights) {
  let moves = false;
  for (const { target, contentRect } of entries) {
    if (
      !observed.has(target) ||
      fixed.has(target) ||
      target.matches?.('[data-panel-id]')
    ) {
      moves = true;
      continue;
    }
    const height = contentRect.height;
    if (heights.get(target) !== height) moves = true;
    heights.set(target, height);
  }
  return moves;
}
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
    this._leftStackLayoutFrame = null;
    this._leftStackMutationObserver = null;
    this._leftStackPreferredPanelId = null;
    this._leftStackReconsiderAutoCollapse = false;
    this._leftStackResizeObserver = null;
    this._leftStackSizeTargets = new Set();
    this._leftStackFixedTargets = new Set();
    this._leftStackContentHeights = new WeakMap();
    this._rightStackHudTransitionHandler = null;
    this._rightStackLayoutFrame = null;
    this._rightStackMutationObserver = null;
    this._rightStackPreferredPanelId = null;
    this._rightStackReconsiderAutoCollapse = false;
    this._rightStackResizeObserver = null;
    this._rightStackSizeTargets = new Set();
    this._rightStackFixedTargets = new Set();
    this._rightStackContentHeights = new WeakMap();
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
      this._rightStackResizeObserver = new ResizeObserver((entries) => {
        if (
          resizeMovesRail(
            entries,
            this._rightStackSizeTargets,
            this._rightStackFixedTargets,
            this._rightStackContentHeights,
          )
        )
          this._scheduleRightPanelLayout();
      });
      const fixed = this._rightStackFixedTargets;
      for (const element of [
        stack,
        this._ppToggles,
        globalContextPanel,
        ...document.querySelectorAll(RIGHT_STACK_OBSTACLE_SELECTOR),
      ]) {
        if (!element || fixed.has(element)) continue;
        fixed.add(element);
        this._rightStackResizeObserver.observe(element);
      }
      this._observeRightStackSizeTargets();
    }

    if (typeof MutationObserver !== 'undefined') {
      this._rightStackMutationObserver = new MutationObserver((records) => {
        const relevant = records.filter(
          (record) =>
            !isPanelRailMutation(record) && isStructuralRailMutation(record),
        );
        if (!relevant.length) return;
        if (relevant.some(({ type }) => type === 'childList'))
          this._observeRightStackSizeTargets();
        this._scheduleRightPanelLayout({
          reconsiderAutoCollapse: relevant.some(
            (record) =>
              record.target === stack &&
              record.attributeName === 'data-corner-reserve',
          ),
        });
      });
      this._rightStackMutationObserver.observe(stack, {
        subtree: true,
        childList: true,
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

  _observeRightStackSizeTargets() {
    if (!this._rightStackResizeObserver) return;
    observeRailSizeTargets(
      this._rightStackResizeObserver,
      this._rightPanelStack,
      this._rightStackSizeTargets,
      this._rightStackFixedTargets,
      this._rightStackContentHeights,
    );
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

  _initLeftPanelAdaptiveLayout() {
    if (this.destroyed) return;
    const stack = this._leftPanelStack;
    if (!stack) return;

    if (typeof ResizeObserver !== 'undefined') {
      this._leftStackResizeObserver = new ResizeObserver((entries) => {
        if (
          resizeMovesRail(
            entries,
            this._leftStackSizeTargets,
            this._leftStackFixedTargets,
            this._leftStackContentHeights,
          )
        )
          this._scheduleLeftPanelLayout();
      });
      const fixed = this._leftStackFixedTargets;
      for (const element of [
        stack,
        ...document.querySelectorAll(LEFT_STACK_OBSTACLE_SELECTOR),
      ]) {
        if (fixed.has(element)) continue;
        fixed.add(element);
        this._leftStackResizeObserver.observe(element);
      }
      this._observeLeftStackSizeTargets();
    }

    if (typeof MutationObserver !== 'undefined') {
      this._leftStackMutationObserver = new MutationObserver((records) => {
        // The credits are observed for their lines coming and going, text
        // included: only the stack's own text is left to the ResizeObserver.
        const relevant = records.filter(
          (record) =>
            !isPanelRailMutation(record) &&
            (isStructuralRailMutation(record) ||
              !stack.contains(record.target)),
        );
        if (!relevant.length) return;
        if (relevant.some(({ type }) => type === 'childList'))
          this._observeLeftStackSizeTargets();
        this._scheduleLeftPanelLayout();
      });
      this._leftStackMutationObserver.observe(stack, {
        subtree: true,
        childList: true,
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

  _observeLeftStackSizeTargets() {
    if (!this._leftStackResizeObserver) return;
    observeRailSizeTargets(
      this._leftStackResizeObserver,
      this._leftPanelStack,
      this._leftStackSizeTargets,
      this._leftStackFixedTargets,
      this._leftStackContentHeights,
    );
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
      '_leftStackSizeTargets',
      '_leftStackFixedTargets',
      '_rightStackSizeTargets',
      '_rightStackFixedTargets',
    ])
      this[field].clear();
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
