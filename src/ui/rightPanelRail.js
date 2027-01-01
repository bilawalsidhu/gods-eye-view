import {
  allocatePanelStackHeights,
  panelStackAutoCollapseIndices,
} from '../panelStackLayout.js';
import {
  MOBILE_SHELL_MEDIA_QUERY,
  preferredFirst,
  resolveHudRailLayout,
  visibleObstacles,
} from './panelRailGeometry.js';

import { settleSideAccordion } from './panelAccordion.js';

const pendingCollapseRetries = new WeakSet();
const settledContextHeights = new WeakMap();
/** By panel: its height as last measured, its scroller, and how tall what that
 *  held was. */
const measuredContents = new WeakMap();

/**
 * The scroller a panel's contents run past, or null where they do not (they
 * are as tall as the scroller then, not as they are) or more than one scrolls.
 * One laid out with no box of its own (`display: contents`, inside a scroller)
 * does not.
 */
function overflownScroller(panel) {
  const boxes = [
    ...(panel.querySelectorAll?.('[data-rail-scroller]') ?? []),
  ].filter((scroller) => scroller.clientHeight > 0);
  const [scroller] = boxes;
  return boxes.length === 1 && scroller.scrollHeight > scroller.clientHeight
    ? scroller
    : null;
}

/**
 * Whether a mutation is inside a panel's scroller: it changes how tall the
 * panel's contents are, and nothing else of the rail.
 * @param {MutationRecord} record Observed mutation.
 */
export function isRailScrollerMutation({ target, type }) {
  const element = target.nodeType === 1 ? target : target.parentElement;
  const from = type === 'attributes' ? element?.parentElement : element;
  return Boolean(from?.closest?.('[data-rail-scroller]'));
}

/**
 * Where the left rail's top will settle, not where it is mid-transition:
 * nothing re-runs this pass when the `top` animation ends (ResizeObserver
 * ignores moves). Returns NaN when there is no left rail.
 */
function settledLeftRailTop(leftStack, viewportHeight, getComputedStyle) {
  const top = leftStack?.getBoundingClientRect().top;
  if (!Number.isFinite(top)) return NaN;
  const transition = leftStack
    .getAnimations?.()
    .find((animation) => animation.transitionProperty === 'top');
  if (!transition) return top;
  const keyframes = transition.effect?.getKeyframes?.() || [];
  const targetTop = parseFloat(keyframes.at(-1)?.top);
  const currentTop = parseFloat(getComputedStyle(leftStack).top);
  // The rect and the computed `top` move together; keep any offset between them.
  if (Number.isFinite(targetTop) && Number.isFinite(currentTop))
    return top + targetTop - currentTop;
  const targetPct = parseFloat(leftStack.dataset?.safeTopPct);
  return Number.isFinite(targetPct) ? (targetPct * viewportHeight) / 100 : top;
}

/**
 * An element's CSS `top` in pixels where it will settle: the end of a running
 * `top` transition, else its computed value. NaN when it cannot be read.
 */
function settledCssTop(element, getComputedStyle) {
  if (!element) return NaN;
  const transition = element
    .getAnimations?.()
    .find((animation) => animation.transitionProperty === 'top');
  const target = parseFloat(transition?.effect?.getKeyframes?.().at(-1)?.top);
  if (Number.isFinite(target)) return target;
  return parseFloat(getComputedStyle(element).top);
}

/**
 * Measure and place the right panel rail for one synchronous layout pass.
 * The caller owns scheduling, obstacle selection, disclosure preferences and
 * persistence. Auto-collapse is presentation only and reports through callbacks.
 * @param {object} options Live DOM and caller policy.
 * @param {HTMLElement} options.stack Rail element.
 * @param {Iterable<HTMLElement>} options.obstacles Caller-selected obstacle nodes.
 * @param {Window} options.windowRef Viewport and style reader.
 * @param {{visible: boolean, variant: string}} options.hud Current HUD presentation.
 * @param {string} options.preferredPanelId Most recently opened panel.
 * @param {Function} options.onCollapse Present a panel's collapse:
 *   `(panel, {collapsed, auto})`.
 * @param {Function} options.onRetry Request another pass after automatic collapse.
 * @param {Function} [options.getComputedStyle] Optional DOM style reader override.
 * @param {HTMLElement} options.leftStack Rail supplying the shared top baseline.
 * @param {HTMLElement} options.displayPanel Panel whose allocation owns its scroll.
 * @param {Function} options.readDisplayScrollTop Read the caller's scroll restoration value.
 * @param {Document} [options.documentRef] Document supplying current keyboard focus.
 * @param {boolean} [options.contentsOnly] Only what is in the panels' scrollers
 *   changed since the last pass (`isRailScrollerMutation`). A panel whose
 *   contents ran past its scroller then and do now is as much taller as they
 *   are: worked out so, without lifting its height to measure it, which lays
 *   the whole column out twice more.
 */
export function layoutRightPanelRail({
  stack,
  obstacles,
  windowRef,
  hud,
  preferredPanelId,
  onCollapse,
  onRetry,
  leftStack,
  displayPanel,
  readDisplayScrollTop,
  documentRef = stack?.ownerDocument,
  contentsOnly = false,
  getComputedStyle = (element) => windowRef.getComputedStyle(element),
}) {
  if (!stack) return;
  // A collapse may schedule one follow-up, which only measures and allocates.
  const isCollapseRetry = pendingCollapseRetries.delete(stack);

  // Other CSS may hide a panel, such as an event view: it is not laid out.
  // Exclusive presentation hides collapsed panels itself; those stay in the
  // rail so they can be restored.
  const hiddenByRail = (panel) =>
    stack.classList.contains('layout-exclusive') &&
    panel.classList.contains('collapsed');
  const panels = [...stack.children].filter(
    (panel) =>
      panel.matches('[data-panel-id]') &&
      !panel.hidden &&
      (hiddenByRail(panel) || getComputedStyle(panel).display !== 'none'),
  );
  if (!hud.visible || hud.variant !== 'tactical') {
    for (const panel of panels.filter((item) =>
      item.classList.contains('layout-auto-collapsed'),
    )) {
      onCollapse(panel, { collapsed: false, auto: null });
    }
  }
  // One panel is open per desktop side; this marker is distinct from
  // Tactical's space-based collapse.
  const isMobile = windowRef.matchMedia(MOBILE_SHELL_MEDIA_QUERY).matches;
  settleSideAccordion({
    panels,
    enabled: !isMobile,
    preferredPanelId,
    documentRef,
    onCollapse,
  });
  // The desktop panel rail lists every panel, so collapsed ones are hidden.
  // Phones present the rail as tab sheets (mobileShell.js), which choose what
  // shows; hiding collapsed siblings would empty a sheet and its a11y tree.
  const exclusive = !isMobile;
  stack.classList.toggle('layout-exclusive', exclusive);
  for (const panel of panels) {
    if (exclusive && panel.classList.contains('collapsed'))
      panel.setAttribute('aria-hidden', 'true');
    else panel.removeAttribute('aria-hidden');
  }

  if (isMobile) {
    // Only on a change: a class write lays the rail out again
    // (see leftPanelRail.js).
    stack.classList.toggle('layout-focus', false);
    stack.style.removeProperty('--right-stack-safe-top');
    stack.style.removeProperty('--right-stack-max-height');
    for (const panel of panels)
      panel.style.removeProperty('--right-panel-allocated-height');
    stack.dataset.layoutMode = 'mobile';
    return;
  }

  const viewportHeight = Math.max(1, windowRef.innerHeight);
  const safeGap = Math.max(8, viewportHeight * 0.012);
  const stackRect = stack.getBoundingClientRect();
  const leftStackTop = settledLeftRailTop(
    leftStack,
    viewportHeight,
    getComputedStyle,
  );
  // Align with the left rail's buttons, which hold still while its stack moves:
  // the rail's own settled `top` inside the stack, so every left layout is
  // followed (a layout may pin the rail to the stack's top whatever the
  // offset says). The stack's offset is the fallback when there is no rail.
  const leftRailInset = settledCssTop(
    leftStack?.querySelector?.('.gev-panel-rail') ?? null,
    getComputedStyle,
  );
  // A rail that sits lower in its stack has only made room above itself for
  // the open panel's own icon, which stays at the stack's top: the column's
  // top has not moved, so that inset is not followed.
  const leftRailOffset = Number.isFinite(leftRailInset)
    ? Math.min(0, leftRailInset)
    : parseFloat(leftStack?.style.getPropertyValue('--panel-rail-offset')) || 0;
  const alignedTop = Number.isFinite(leftStackTop)
    ? leftStackTop + leftRailOffset
    : viewportHeight * 0.26;
  const obstacleRects = visibleObstacles(
    obstacles,
    stack,
    getComputedStyle,
  ).map(({ rect }) => rect);

  // Auto-collapsed headers contribute the same need even when exclusive
  // presentation hides them. Manually collapsed launchers keep their policy.
  const measuredPanels = panels.filter(
    (panel) =>
      !exclusive ||
      !panel.classList.contains('collapsed') ||
      panel.classList.contains('layout-auto-collapsed'),
  );
  const visiblePanels = panels.filter(
    (panel) => !exclusive || !panel.classList.contains('collapsed'),
  );
  const displayScrollTop = readDisplayScrollTop();
  // Measuring lifts each opted-in scroller's max-height, which clamps its
  // scroll offset; remember the offsets to put back afterwards.
  const scrollers = [
    ...(stack.querySelectorAll?.('[data-rail-scroller]') || []),
  ]
    .map((node) => [node, node.scrollTop || 0])
    .filter(([, top]) => top > 0);
  const naturalHeights = new Map();
  const scrolled = measuredPanels.map(overflownScroller);
  if (contentsOnly)
    measuredPanels.forEach((panel, index) => {
      const last = measuredContents.get(panel);
      const scroller = scrolled[index];
      if (scroller && last?.scroller === scroller)
        naturalHeights.set(
          panel,
          last.height + scroller.scrollHeight - last.content,
        );
    });
  const contents = scrolled.map((scroller) => scroller?.scrollHeight);
  const worked = naturalHeights.size === measuredPanels.length;
  // Remove live height allocations through a synchronous CSS override. Keeping
  // the stored properties intact avoids REMOVE/SET churn on unchanged panels.
  // Do not toggle layout classes here: the class observer schedules new passes.
  if (!worked) stack.setAttribute('data-rail-measuring', '');
  try {
    for (const [index, panel] of measuredPanels.entries()) {
      const collapsed = panel.classList.contains('collapsed');
      const context = panel.id === 'global-context-panel' && !collapsed;
      const moving =
        context && panel.getAttribute('data-context-moving') === 'true';
      const settled = moving ? settledContextHeights.get(panel) : undefined;
      const height =
        settled ??
        (worked ? naturalHeights.get(panel) : undefined) ??
        Math.max(
          panel.getBoundingClientRect().height,
          panel.scrollHeight || 0,
          collapsed ? 42 : 0,
        );
      if (context && !moving) settledContextHeights.set(panel, height);
      naturalHeights.set(panel, height);
      if (settled === undefined)
        measuredContents.set(panel, {
          height,
          scroller: scrolled[index],
          content: contents[index],
        });
    }
  } finally {
    if (!worked) stack.removeAttribute('data-rail-measuring');
    for (const [node, top] of scrollers)
      if (node.scrollTop !== top) node.scrollTop = top;
  }
  const gap = parseFloat(getComputedStyle(stack).rowGap) || 0;
  const naturalHeight =
    measuredPanels.reduce(
      (total, panel) => total + naturalHeights.get(panel),
      0,
    ) +
    gap * Math.max(0, measuredPanels.length - 1);
  // An open Context panel takes the column's full height: up to just under
  // the HUD readouts at the top of the screen, down to the usual bottom.
  const contextOpen = panels.some(
    (panel) =>
      panel.id === 'global-context-panel' &&
      !panel.classList.contains('collapsed'),
  );
  // Every panel starts level with the left rail, open or not, so the two
  // rails line up in every HUD layout (Minimal has no top-right readout to
  // push this column down). Context is the only panel that stretches to the bottom.
  // One panel alone in this column (its rail hidden while it is open): its
  // lane includes the rail's gutter it moves over.
  const soleOpen = Boolean(stack.querySelector?.('.ui-rail--sole-open'));
  const gutter = soleOpen
    ? parseFloat(
        getComputedStyle(stack).getPropertyValue('--panel-rail-clearance'),
      ) || 48
    : 0;
  const rtl = documentRef?.documentElement?.dir === 'rtl';
  const reserve = Number(stack.dataset.cornerReserve) || 0;
  const layoutFrom = (baseTop) =>
    resolveHudRailLayout({
      viewportHeight,
      panelHeight: naturalHeight,
      laneLeft: stackRect.left - (rtl ? gutter : 0),
      laneRight: stackRect.right + (rtl ? 0 : gutter),
      obstacles: obstacleRects,
      baseTop,
      baseBottom: viewportHeight * 0.96,
      gap: safeGap,
      align: 'start',
    });
  // A lone panel lines up with the left column's top while nothing is
  // docked and what it shows fits there; it rises to the top-right row when
  // something is docked or its content needs the room. Leaving the raised
  // top takes a margin of spare room, so content that changes as it scrolls
  // does not make it jump.
  let layout = layoutFrom(alignedTop);
  if (soleOpen && layout) {
    const raised = stack.dataset.soleTop === 'raised';
    const margin = raised ? Math.max(24, viewportHeight * 0.03) : 0;
    const fitsAligned =
      reserve === 0 && naturalHeight + margin <= layout.maxHeight;
    if (!fitsAligned) layout = layoutFrom(0);
    stack.dataset.soleTop = fitsAligned ? 'aligned' : 'raised';
  } else delete stack.dataset.soleTop;
  if (!layout) return;
  // The docked view and the mini player sit under Context in this column
  // (ContextView.vue): the room they need comes off its bottom.
  const safeTop = layout.safeTop;
  const safeBottom = layout.safeBottom - reserve;
  const availableHeight = Math.max(0, layout.maxHeight - reserve);
  const stabilityBand = Math.max(48, viewportHeight * 0.06);
  const wasFocused = stack.classList.contains('layout-focus');
  const shouldFocus =
    contextOpen ||
    (wasFocused
      ? naturalHeight >= availableHeight - stabilityBand
      : naturalHeight > availableHeight);
  const layoutTop = shouldFocus ? safeTop : layout.top;
  const collapsedHeight = visiblePanels.reduce(
    (total, panel) =>
      panel.classList.contains('collapsed')
        ? total + naturalHeights.get(panel)
        : total,
    0,
  );
  const expandedPanelsInDomOrder = visiblePanels.filter(
    (panel) => !panel.classList.contains('collapsed'),
  );
  const focusedExpandedPanel = expandedPanelsInDomOrder.find((panel) =>
    panel.contains(documentRef.activeElement),
  );
  const preferredExpandedPanel =
    expandedPanelsInDomOrder.find((panel) => panel.id === preferredPanelId) ||
    focusedExpandedPanel;
  // Match the left lane: allocation order follows the latest explicit
  // disclosure, not DOM order. A focused panel is the fallback owner so
  // temporary presentation collapse never strands keyboard focus.
  const expandedPanels = preferredFirst(
    expandedPanelsInDomOrder,
    preferredExpandedPanel,
  );
  const expandedAvailableHeight = Math.max(
    0,
    safeBottom -
      layoutTop -
      collapsedHeight -
      gap * Math.max(0, visiblePanels.length - 1),
  );
  const expandedHeights = allocatePanelStackHeights({
    naturalHeights: expandedPanels.map((panel) => naturalHeights.get(panel)),
    availableHeight: expandedAvailableHeight,
  });
  // Other HUD variants restore automatic collapse at the start of each pass.
  // Do not immediately collapse those panels again and schedule a loop.
  const autoCollapseIndices =
    hud.visible && hud.variant === 'tactical'
      ? panelStackAutoCollapseIndices({
          naturalHeights: expandedPanels.map((panel) =>
            naturalHeights.get(panel),
          ),
          allocatedHeights: expandedHeights,
          collapseLaterPanels: shouldFocus && hud.variant === 'tactical',
        })
      : [];
  if (!isCollapseRetry && autoCollapseIndices.length) {
    for (const index of autoCollapseIndices) {
      const panel = expandedPanels[index];
      onCollapse(panel, { collapsed: true, auto: 'layout' });
    }
    pendingCollapseRetries.add(stack);
    onRetry();
    return;
  }
  const contextIndex = expandedPanels.findIndex(
    ({ id }) => id === 'global-context-panel',
  );
  if (contextIndex >= 0) {
    const used = expandedHeights.reduce((total, height) => total + height, 0);
    expandedHeights[contextIndex] += Math.max(
      0,
      expandedAvailableHeight - used,
    );
  }
  // Write-if-changed. This pass runs on the 500 ms stats cadence. Rewriting
  // an unchanged allocation wakes the world-overlay occluder observer and
  // defeats parked-idle render savings. Measurement leaves these values intact.
  expandedPanels.forEach((panel, index) => {
    const next = `${expandedHeights[index].toFixed(1)}px`;
    if (
      panel.style.getPropertyValue('--right-panel-allocated-height') !== next
    ) {
      panel.style.setProperty('--right-panel-allocated-height', next);
    }
  });
  for (const panel of panels) {
    if (expandedPanels.includes(panel)) continue;
    panel.style.removeProperty('--right-panel-allocated-height');
  }

  stack.style.setProperty(
    '--right-stack-safe-top',
    `${layoutTop.toFixed(1)}px`,
  );
  stack.style.setProperty(
    '--right-stack-max-height',
    `${Math.max(0, safeBottom - layoutTop).toFixed(1)}px`,
  );
  stack.classList.toggle('layout-focus', shouldFocus);
  stack.dataset.layoutMode = shouldFocus ? 'focus' : 'normal';
  stack.dataset.safeTop = layoutTop.toFixed(1);
  stack.dataset.safeBottom = safeBottom.toFixed(1);
  // Where the column could end with no room kept under it: the dock and the
  // mini player stand on this line (ContextView.vue), so where they sit
  // never depends on how tall the panel above them is.
  stack.dataset.columnBottom = layout.safeBottom.toFixed(1);
  stack.dataset.availableHeight = availableHeight.toFixed(1);
  stack.dataset.requiredHeight = naturalHeight.toFixed(1);
  stack.dataset.expandedCount = String(expandedPanels.length);

  if (displayPanel && expandedPanels.includes(displayPanel)) {
    const scroller = displayPanel;
    const maxScrollTop = Math.max(
      0,
      scroller.scrollHeight - scroller.clientHeight,
    );
    scroller.scrollTop = Math.min(displayScrollTop, maxScrollTop);
  }
}
